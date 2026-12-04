---
name: studio-design
description: Develop an animated production's visual design - style guide, character design sheets, expression sheets, turnarounds, environments, props and style references - with configured image-generation models, keeping every design consistent and on model. Use when defining the look, designing or revising a character, environment or prop, or writing image prompts for designs.
---

# Character and environment design

## Style guide first

`production/STYLE_GUIDE.md` turns the owner's taste into rules a model can follow:

- medium and rendering (for example cel-shaded 2D, stop-motion clay, painterly 3D);
- palette with named colors and where each is used;
- shape language and proportions (head-to-body ratio, silhouettes);
- line, texture and shading;
- lighting conventions (key direction, contrast, time-of-day palette);
- camera conventions (agreed with the cinematographer);
- "do not" rules: things the models tend to add that the film never has.

Tie each rule to a decision (`D-NNNN`) or a canonical asset. Rules without an approved source are
proposals; mark them so.

## What to design, per asset type

| Type | Files (roles) |
| --- | --- |
| character | `design-sheet` (full body, key colors), `turnaround` (front, 3/4, side, back), `expression-sheet`, optional `pose-sheet`, `costume-<variant>` |
| environment | `establishing` (wide), `plan` (top-down layout with camera positions), `detail-<area>`, `lighting-<time>` |
| prop | `design` (several angles), `scale` (next to a character) |
| style | `reference-<n>` (approved look references) |

Roles become file names in the version directory, for example
`assets/characters/mina/v002/turnaround.png`.

## Generating designs

```bash
scripts/studio asset add mina --type character --name "Mina"
scripts/studio generate-media assets/characters/mina --model <image model> \
  --prompt-file production/assets/characters/mina/prompts/turnaround.md --count 4 \
  --ref reference_image=assets/style-references/look/v001/reference-1.png
scripts/studio jobs poll
scripts/studio asset version mina --from-take "assets/characters/mina/takes/i003#2:turnaround" \
  --from-take "assets/characters/mina/takes/i004#1:expression-sheet" --notes "rounder face per D-NNNN"
```

`#N` picks the Nth output of a take. Keep prompt files next to the asset (`prompts/`); they are
how a design is reproduced or varied later.

Prompt craft for consistency:

- restate fixed traits in every prompt (proportions, colors by name, costume, hair) instead of
  relying on "same as before";
- pass the canonical design as a reference image whenever the model accepts references;
- one design per image (a turnaround is one image of four views, not four images);
- neutral lighting and plain backgrounds for design sheets, so later shots can relight them.

## Canonical designs

A version becomes canonical only when the owner approves it: tell the director which version you
recommend and why; the director files `scripts/studio request asset <id> <version>`. Shots past
keyframes must use canonical versions. A revised design is a new version; once approved it
supersedes the old one, and the director decides which shots must be updated.
