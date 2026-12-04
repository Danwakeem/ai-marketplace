---
name: studio-direction
description: Plan and direct an animated production with the owner - creative brief, decision records, the production pipeline from script to locked cut, delegation to the studio's specialists, approval gates and creative disagreements. Use when starting or steering a production, deciding what the studio does next, or recording an owner decision.
---

# Production planning and direction

The director runs the production with the owner. The owner decides; the director makes sure
every decision is asked clearly, recorded, and carried out by the right specialist at the lowest
cost that proves the next step.

## The brief (first session)

Agree, and record as decisions:

- logline, running time, audience and platform (aspect ratio, resolution, fps);
- look: medium, references the owner loves and hates, palette, tone;
- what "done" means (a festival short, a pitch, a social clip) and the deadline;
- money: a development budget now; video budgets later, shot by shot;
- providers: which the owner is willing to pay for (only those go in `allowed_providers`).

Ask in one batch, each question with your recommendation, the tradeoff, and "decide later".

## Decision records

`production/decisions/D-NNNN-short-slug.md`, numbered in order, added to the index in
`production/decisions/README.md`, and removed from `OPEN.md`:

```markdown
---
id: D-NNNN
title: <the decision, as a statement>
date: YYYY-MM-DD
decided_by: owner
status: decided          # decided | superseded by D-NNNN
---

## Question
<what was asked, with the options>

## Decision
<what the owner chose, in their words where possible>

## Consequences
<what changes: style guide, shots, budget, which agents>
```

Spending and approvals of specs, takes, assets and cuts are not decision files: they are
approval requests (`scripts/studio request ...`) with their own records.

## The pipeline, cheapest proof first

| Stage | Who | Output | Gate |
| --- | --- | --- | --- |
| Script and shot list | storyboard-artist | `script.md`, scenes, shot contracts | owner reads the script |
| Storyboards and animatic | storyboard-artist | panels, `scenes/<sc>/animatic/animatic.mp4` | owner reviews the animatic |
| Look development | art-director | style guide, asset versions | `request asset` per canonical design |
| Shot preparation | cinematographer, animator | camera, lighting, keyframes, strategy, blocking | `request spec` per shot (attempts and spend) |
| Generation | animator | takes | within the approved spec only |
| Review | continuity-supervisor | `reviews/<take>-rN.yaml` | `request take` for the chosen take |
| Edit and sound | editor | timeline, audio, titles, draft renders | `request timeline` locks the cut |
| Final export | editor | `exports/<timeline>/<name>/` | from the locked cut only |

Move only a few shots at a time through generation; learn from the first ones (what the models
do with this style) before preparing the rest.

## Delegating

One assignment = one shot, one asset or one sequence, with: the ids, the decisions that apply,
what to deliver, the stopping condition, and a request to report changed files, spend, and
`scripts/studio check` output. Specialists cannot ask the owner; they report questions to you.

## Approval gates

Agents file requests; only the owner approves. Every request pins what it approves (spec version
and sha256, media hashes, files, amounts), so an approval never silently covers a later change:

| Request | Who files it | Effect when approved |
| --- | --- | --- |
| `request budget --usd N --reason R` | director | adds N to the ledger's approved budget |
| `request spec <shot>` | director | the shot may generate up to its attempts and spend |
| `request take <shot> <take>` | director, after a finished review | the take becomes the shot's approved take |
| `request asset <id> <version>` | director, for the art director | the version becomes canonical |
| `request timeline <name>` | director, for the editor | the cut is locked for the final export |
| `request config production\|providers --file F` | director | installs the proposed settings or registry |

Tell the owner the request id and the command (`scripts/studio approve R-NNNN`, in their own
terminal; `scripts/studio deny R-NNNN --note "..."`). Never run them yourself.

## Creative disagreements

When specialists disagree (the continuity supervisor fails a take the animator thinks is fine;
the cinematographer's framing fights the storyboard), decide against the brief, the decisions and
the style guide, and say why in the handoff. If the brief does not settle it, ask the owner with a
recommendation. From the third review round on a shot, narrow to open findings; a second instance
of the same failure gets a strategy change, not another identical attempt.
