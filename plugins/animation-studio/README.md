# Animation studio

A portable, director-led AI animation team that works with you to produce animated films. You
are the owner: you decide the story, the look, the money and every approval. The agents plan,
design, shoot, generate, review and edit. All production state lives in files in your
repository, so a production resumes on any machine, in OpenCode, Claude Code or Codex.

- [The agents](#the-agents) and [skills](#the-skills)
- [Install](#install)
- [Your first production (OpenCode)](#your-first-production-opencode)
- [The production workspace](#the-production-workspace)
- [Shot contracts and their lifecycle](#shot-contracts-and-their-lifecycle)
- [Approvals, budgets and what is enforced where](#approvals-budgets-and-what-is-enforced-where)
- [Providers and models](#providers-and-models)
- [Sharing media across machines](#sharing-media-across-machines)
- [Harness support](#harness-support)
- [What was tested, and limitations](#what-was-tested-and-limitations)

## The agents

| Agent | Mode | Job |
| --- | --- | --- |
| `director` | main agent | Works with you on vision, story and style; plans; delegates; sets budgets and approval gates by filing requests; keeps decisions, status and the handoff. Never approves anything for you. |
| `storyboard-artist` | subagent | Script, scenes and shot lists; timing, intent and ordered actions; required characters, environments and props; storyboards and animatics before paid video; splits complex actions into achievable shots. |
| `art-director` | subagent | Style guide; character, expression, turnaround, environment, prop and style designs with image models; the versioned asset catalog; recommends versions for canonical status. |
| `cinematographer` | subagent | Camera, lens, framing, lighting, composition and movement; first, last and intermediate keyframes; references that constrain the video models; continuity between adjacent shots. |
| `animator` | subagent | Chooses the generation strategy and model from the registry; motion blocking (Blender); generates takes within the approved attempts and spend; changes approach after failures. |
| `continuity-supervisor` | subagent, reviewer family | Independent, evidence-backed reviews of takes: identity, action, consistency, camera, object permanence, timing, continuity; states limitations; recommends approve, revise or escalate. Cannot modify what it reviews. |
| `editor` | subagent | Timelines that use approved takes only, sound, subtitles and titles, FFmpeg renders (Remotion where it fits) with reproducible `render.json` and `render.sh`. |

Definitions: [`definitions/`](definitions/) (one canonical file per agent; native files for each
harness are generated). Model ids never appear in them.

## The skills

| Skill | Covers |
| --- | --- |
| [`animation-studio-setup`](skills/animation-studio-setup/SKILL.md) | project setup: scaffold, configuration, ignore rules, media sharing, updates |
| [`studio-direction`](skills/studio-direction/SKILL.md) | production planning and direction, decision records, the pipeline, gates |
| [`studio-storyboarding`](skills/studio-storyboarding/SKILL.md) | script, shot contracts, storyboards, animatics |
| [`studio-design`](skills/studio-design/SKILL.md) | style guide, character and environment design |
| [`studio-assets`](skills/studio-assets/SKILL.md) | asset catalog, versions, canonical promotion |
| [`studio-cinematography`](skills/studio-cinematography/SKILL.md) | camera, lighting, keyframes, continuity |
| [`studio-motion-blocking`](skills/studio-motion-blocking/SKILL.md) | Blender blocking and reference media |
| [`studio-providers`](skills/studio-providers/SKILL.md) | capability registry, model selection, integrations |
| [`studio-generation`](skills/studio-generation/SKILL.md) | jobs, attempts, failures, interrupted jobs |
| [`studio-continuity`](skills/studio-continuity/SKILL.md) | continuity and quality review |
| [`studio-editing`](skills/studio-editing/SKILL.md) | timelines, sound, titles, renders |
| [`studio-budget`](skills/studio-budget/SKILL.md) | budgets, estimates, the ledger, reconciliation |
| [`animation-studio-resume`](skills/animation-studio-resume/SKILL.md) | status, handoff and resume |

## Install

Requirements: Node.js 22.18 or newer (the installer runs TypeScript directly; the project
tooling needs Node 22), git, and FFmpeg with ffprobe for video work. Blender is optional (motion
blocking). Nothing else is installed by the studio.

```bash
git clone https://github.com/Danwakeem/ai-marketplace ~/src/ai-marketplace
cd ~/src/ai-marketplace
node scripts/install-agents.ts install --plugin animation-studio --harness opencode --dry-run
node scripts/install-agents.ts install --plugin animation-studio --harness opencode
```

| Harness | Install | Start the director | Resume |
| --- | --- | --- | --- |
| OpenCode | `install-agents.ts install --plugin animation-studio --harness opencode` (agents, `/studio-resume`, skills into `~/.config/opencode/`) | pick `director` (a primary agent) | `/studio-resume` |
| Claude Code | `/plugin marketplace add Danwakeem/ai-marketplace`, then `/plugin install animation-studio@danwakeem-ai-marketplace` | `claude --agent animation-studio:director` | `/animation-studio:resume` |
| Claude Code, without the plugin | `install-agents.ts install --plugin animation-studio --harness claude` | `claude --agent director` | `/studio-resume` |
| Codex | the plugin for skills, plus `install-agents.ts install --plugin animation-studio --harness codex --components agents,profiles` | `codex --profile studio-director` | `$animation-studio-resume` |

The installer keeps a separate manifest per team (`~/.config/animation-studio/installed.json`;
`<project>/.animation-studio/installed.json` with `--scope project`), so the studio and the
engineering team install side by side and never manage each other's files. `update`, `list` and
`uninstall` take the same `--plugin animation-studio`. Codex agents are named `studio-*`.

### Models for the agents

Per installation (`--config FILE`, default `~/.config/animation-studio/config.json`), never in
the definitions:

```json
{
  "models": {
    "opencode": {
      "director": "anthropic/claude-opus-5-5",
      "storyboard-artist": "anthropic/claude-sonnet-5-5",
      "art-director": "anthropic/claude-sonnet-5-5",
      "cinematographer": "anthropic/claude-sonnet-5-5",
      "animator": "anthropic/claude-sonnet-5-5",
      "editor": "anthropic/claude-sonnet-5-5",
      "continuity-supervisor": "openai/<a vision-capable model>"
    }
  }
}
```

Give the continuity supervisor a vision-capable model, ideally from another family than the
authors (the installer warns when they share one). In Claude Code or Codex, which run one model
family, set `review.command` in `production/production.yaml` to run the review in another
harness, for example `opencode run --agent continuity-supervisor`.

## Your first production (OpenCode)

1. **Install** the agents (above) and confirm FFmpeg: `ffmpeg -version && ffprobe -version`.
2. **Create the repository**: `mkdir -p ~/films/first-short && cd ~/films/first-short && git init`.
3. **Start OpenCode** there, press Tab until the agent is `director`, and say:
   *"Set up an animation production in this repository. Working title: First Short."*
   The director loads skill `animation-studio-setup`, asks you a short batch of questions
   (format, development budget, providers, approvals, media sharing), and runs the scaffold.
   (By hand: `node ~/.config/opencode/skills/animation-studio-setup/scripts/studio-scaffold.mjs --title "First Short"`.)
4. **Open a second terminal** in the same directory. This is where you approve things:
   `scripts/studio status` shows what is waiting, `scripts/studio approve R-NNNN` approves
   (you type `approve R-NNNN` to confirm), `scripts/studio deny R-NNNN --note "why"` refuses.
   Agents cannot do this: their rules deny the commands, and the tooling confirms on your terminal.
5. **Rehearse for free.** The scaffold starts in `generation.mode: dry-run` with only the `mock`
   provider allowed. To rehearse the full pipeline with test-pattern media, set
   `generation.mode: live` in `production/production.yaml` (mock is free and offline), and ask:
   *"Let's rehearse with the mock provider: one scene, two shots, through to a rendered cut."*
   Approve the budget, asset, spec, take and timeline requests as they come in. At the end,
   `production/exports/main/main/main.mp4` exists and `scripts/studio check` passes.
6. **Brief the real film.** In a fresh session (`/studio-resume`), discuss logline, length,
   look and audience. The director records decisions in `production/decisions/` and has the
   storyboard artist write the script and an animatic before anything costs money.
7. **Enable one paid provider** when you are ready:
   - create the key on the provider's site and put it in the git-ignored `.env`
     (`FAL_KEY=...` or `OPENROUTER_API_KEY=...`; see `.env.example`);
   - add a model to `production/providers.yaml` from
     `skills/studio-providers/references/registry-examples.yaml`, after checking its
     capabilities and **setting its price** from the provider's price list;
   - add the provider to `generation.allowed_providers`;
   - approve a small budget first (`scripts/studio request budget` comes from the director).
8. **Work shot by shot.** Approve canonical designs, then each shot spec (which caps its
   attempts and spend), review the continuity supervisor's verdicts, approve takes, and finally
   lock the cut. `scripts/studio cost` always shows approved, reserved, charged and remaining.
9. **Stop any time.** The director writes `production/HANDOFF.md` and commits the records.
   Next time, on any machine: `git pull`, sync media (below), open OpenCode, `/studio-resume`.

## The production workspace

```text
AGENTS.md                         studio rules for every agent (section added to an existing file)
.env.example                      provider key names (the real .env is git-ignored)
.animation-studio/managed.lock    files the scaffold manages
scripts/studio                    the tooling (scripts/studio-lib/*.mjs), Node built-ins only
scripts/studio-blocking.py        headless Blender motion blocking
production/
  production.yaml                 format, budget settings, generation mode, providers allowed (owner-controlled)
  providers.yaml                  capability registry: models, inputs, limits, prices (owner-controlled)
  script.md  STYLE_GUIDE.md  HANDOFF.md  STATUS.md (generated)
  decisions/                      D-NNNN records, README index, OPEN.md
  approvals/                      R-NNNN requests and the owner's decisions (tooling only)
  proposals/                      proposed changes to owner-controlled files
  schemas/                        versioned JSON Schemas (managed)
  assets/catalog.yaml             assets and immutable versions
  assets/{characters,environments,props,style-references}/<id>/vNNN/
  scenes/sc01/scene.yaml
  scenes/sc01/shots/sh010/        shot.yaml, references/, keyframes/, motion/, prompts/, takes/, reviews/
  scenes/sc01/animatic/
  audio/{dialogue,music,effects}/ titles/
  edits/main.yaml                 timelines
  exports/<timeline>/<name>/      renders with render.json and render.sh (never overwritten)
  ledger/ledger.jsonl             append-only budget ledger (tooling only)
```

Every manifest carries a versioned schema id (`animation-studio/shot@1`, …), validated by
`scripts/studio check`. The tooling commands, grouped:

| Command | What it does |
| --- | --- |
| `studio status [--write]` | board, pending approvals, jobs, blockers, next actions (`STATUS.md`) |
| `studio check` | schemas, references, hashes, lifecycle, approvals vs ledger, timelines, secrets |
| `studio cost [--json]` | approved, reserved, charged, remaining, unknown costs, per shot |
| `studio-scaffold.mjs` (setup skill) | initialize or update the workspace without overwriting |
| `studio render <timeline>` | reproducible FFmpeg assembly of approved takes |
| `studio new`, `shot status`, `spec sync/bump`, `keyframe`, `reference` | planning |
| `studio asset add/version`, `promote` | assets |
| `studio estimate`, `generate`, `generate-media`, `jobs poll/list/cancel/reconcile` | paid generation |
| `studio frames`, `review init`, `take reject`, `animatic` | review and editorial |
| `studio request …`, `approve`, `deny`, `ledger adjust` | approvals (the last three are the owner's) |
| `studio providers`, `media verify/missing/list` | registry and media |

## Shot contracts and their lifecycle

A shot (`production/scenes/sc01/shots/sh010/shot.yaml`) is a contract, like the engineering
team's task contracts. Its `spec` holds the narrative purpose, duration and aspect ratio,
canonical character, environment and prop references (asset + version), ordered actions,
camera and lighting, keyframes and references (each pinned by sha256), continuity constraints,
acceptance criteria, the preferred strategy (capability and model), and limits (max attempts and
spend). Its `state` holds the status, the approved spec request, the approved take and history.

```text
planned → storyboarded → keyframes-ready → awaiting-approval → generating → in-review → approved → edited
                 ↘ revision ↗ (from any later state, with a note)      blocked (with a reason)
```

- `awaiting-approval` is set by `studio request spec`; `generating` only by the owner approving
  it; `in-review` when a take finishes; `approved` only by the owner approving a take; `edited`
  when an approved take is rendered from a locked cut.
- An approval covers one spec version and its sha256. Changing an approved spec needs
  `studio spec bump` and a new approval; `check` and `generate` both detect an edited spec.
- Takes and reviews name the exact spec version and hash; reviews pin the take's media hashes.
- Rejected and failed takes stay on disk; new takes get new numbers; approved media is never
  overwritten (changed media fails `check`).

## Approvals, budgets and what is enforced where

| Control | Enforced by |
| --- | --- |
| No spending without an approved budget; per-shot spend and attempt caps | `scripts/studio` (estimate → reservation → submission), refusing before any request is sent |
| Unpriced models refused (unless the owner set a reserve); loose-job cap | `scripts/studio` |
| No duplicate submissions after interruptions | job ids written immediately; unknown outcomes block new takes until reconciled; identical in-flight requests refused |
| Owner-only approvals | confirmation typed on the owner's terminal (`approvals.allow_flag: false`, the default) |
| Agents never run `approve`, `deny`, `ledger adjust`, `--not-submitted`; never edit approvals, the ledger, settings, takes or tooling; never read `.env` | per-agent rules: **native** in OpenCode, **adapted** (guard hook, fails closed) in Claude Code, **instructions only** in Codex |
| Records consistent and untampered | `scripts/studio check`: hashes, approvals vs ledger, lifecycle, ledger sequence |

Two honest caveats. First, shell rules match command text, so they are guardrails against
mistakes rather than a sandbox: an agent determined to misbehave with an unrestricted shell could
write files directly. Such edits are caught by `scripts/studio check` (hashes, sequence, grants
without approvals) and visible in git history, but not prevented. Second, if you set
`approvals.allow_flag: true`, any process, including an agent in Codex where rules are only
instructions, could pass `--yes`. Keep it `false` unless you need it.

## Providers and models

`production/providers.yaml` is the capability registry. For each model it records the provider,
its model id, kind, capabilities (text-to-image, image-edit, text-to-video, image-to-video,
first-last-frame, multi-reference, reference-video, motion-transfer, video-to-video,
pose-conditioning, depth-conditioning, text-to-speech, music, sound-effects, lip-sync), accepted
input roles and their request fields, parameter mapping, duration, resolution and aspect-ratio
limits, the price (per second, image, request or character) and where it came from. The tooling
refuses jobs a model does not declare support for.

| Integration | In this release | Notes |
| --- | --- | --- |
| mock | adapter | offline, free; FFmpeg test patterns, PNG, WAV |
| fal | adapter (queue API, inputs uploaded to fal storage with an expiry) | any fal model, including ElevenLabs TTS, music and sound effects and lip-sync models; billed cost via the billing events API when an admin key is configured, otherwise the estimate |
| OpenRouter | adapter (video async, images sync) | `usage.cost` recorded per job |
| fal MCP, OpenRouter MCP, ElevenLabs MCP | reuse for discovery only | generating through them bypasses the ledger: deny their generation tools to the studio agents |
| ComfyUI (local, Comfy Cloud) | not an adapter | use by hand, attach results with `--file`; custom nodes run code on the server |
| Blender | `scripts/studio-blocking.py` | headless, Workbench renderer |
| FFmpeg, ffprobe | used directly | render, frames, contact sheets, animatics, probing |
| Remotion | documented in `studio-editing` | render to a file, reference it by path and hash; license applies to companies over 3 people |

Example registry entries, with the date and source they were checked, are in
[`skills/studio-providers/references/registry-examples.yaml`](skills/studio-providers/references/registry-examples.yaml).
Prices are deliberately left unknown there: set them from the provider's price list.

## Sharing media across machines

Manifests are small text and go in git. Every media file they mention is pinned by sha256, so
media can travel separately and be verified:

- by default `.gitignore` keeps video, audio and take outputs out of git, while images that
  become part of the record (canonical asset versions, keyframes) are committed;
- with an object store: `scripts/studio media list > .studio-cache/media.txt`, then
  `rclone copy --files-from .studio-cache/media.txt production/ <remote>:<bucket>/production/`
  (and the reverse), then `scripts/studio media missing` and `scripts/studio media verify`;
- with Git LFS: replace the media lines in `.gitignore` with the setup skill's
  `templates/snippets/gitattributes-lfs.txt`.

Jobs in flight can be collected from any machine (`git pull`, `scripts/studio jobs poll`): the
provider job id is in the take record.

## Harness support

| Capability | OpenCode | Claude Code | Codex |
| --- | --- | --- | --- |
| Agents | native Markdown agents | plugin or `~/.claude/agents` | TOML agents `studio-*` and profiles |
| Director as the main agent | native (`mode: primary`) | native (`claude --agent`) | profile (`codex --profile studio-director`) |
| Delegation allowlist | native | adapted (guard) | instructions only |
| Per-agent file, command and question rules | native | adapted (guard hook, fails closed) | instructions only |
| Step budgets | native | native (`maxTurns`) | instructions only |
| Resume | `/studio-resume` (injects `scripts/studio status`) | `/animation-studio:resume` | `$animation-studio-resume` |
| Budget, attempts, approvals, hashes | `scripts/studio` (identical in every harness) | same | same |

Rule-by-rule detail: [`generated/COMPATIBILITY.md`](generated/COMPATIBILITY.md). No required
control is downgraded: every rule here is a guardrail whose enforced counterpart is the tooling,
and Codex's acceptance of instruction-only rules is explicit in each definition.

## What was tested, and limitations

Verified here (offline, `scripts/check`):

- A whole production with the mock provider through the CLI as separate processes without a
  terminal, as agents run it: budget, designs, canonical approval, shots, keyframes, spec
  approval, a failed take, a retake, the attempt limit, frames and contact sheet, review, take
  approval, a draft cut, a locked cut and its export (FFmpeg 9.1), animatic, status and check.
- Enforcement: production, shot and loose-job limits; unpriced models; disallowed providers;
  dry run; owner-only approvals without a terminal; `allow_flag`; config changes through
  requests; tampered media, edited approved specs and forged ledger grants detected.
- Interrupted submissions: a process killed right after the provider accepted a job; the take
  is never resubmitted, reconcile records the job id, and a fresh clone on "another machine"
  collects the result without a second submission.
- fal and OpenRouter adapters against local fake servers that follow their documented APIs:
  request shapes, input uploads with their expiry and their failures, auth headers, credentials never sent to output hosts (except OpenRouter's
  unsigned URLs on its own host), refused requests released, untrusted URLs not fetched.
- Generation, installation next to the engineering team, collision detection, guard decisions
  for every agent, and the guard failing closed without Node.
- Real discovery without model calls: OpenCode 2.4.3 loads the seven agents with their
  permissions, `/studio-resume` and the 13 skills; `claude plugin validate` passes and an
  isolated Claude Code installs the plugin with its agents and hook; `npx skills add . --list`
  lists the skills.

Not verified, or limited:

- No live provider was called: the fal and OpenRouter adapters follow their documentation as of
  2026-12-04 and are tested against fakes only. Run the opt-in `tests/studio-live-smoke.ts` (it
  spends a little money, capped by you) before relying on a provider.
- No agent was run with a model: discovery and the tooling are tested; agent behavior is not.
- Blender blocking is unverified (Blender was not installed); the 5.x video-output change is
  handled from the release notes but not exercised.
- Codex was not available on the development machine; Codex files are generated and unit-tested
  only.
- fal storage uploads follow fal's documentation and client sources as of 2026-12-06 and are tested
  against fakes only. fal does not confirm a file's expiry when it is uploaded:
  `STUDIO_LIVE=1 FAL_KEY=... node tests/studio-live-upload.ts` uploads a few bytes and watches them
  disappear (it runs no model). Files over 90 MB are refused (no multipart upload).
- No ComfyUI adapter; no subtitle burn-in or text title rendering (use pre-rendered clips).
- Asset reviews are reported in prose, not as review manifests.
- One director session at a time per production; concurrent edits on two machines can conflict
  in the ledger (append-only, easy to merge, then `scripts/studio check`).
