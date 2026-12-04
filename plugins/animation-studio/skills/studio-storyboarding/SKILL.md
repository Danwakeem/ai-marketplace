---
name: studio-storyboarding
description: Write and revise an animated production's script, break scenes into achievable shots for AI video models with timing, narrative intent, ordered actions, required characters, environments and props, continuity and acceptance criteria, and make cheap storyboards and animatics before paid generation. Use when writing a script, creating or editing shot contracts, storyboarding, or building an animatic.
---

# Scriptwriting and storyboarding

## Script

`production/script.md`: a short logline, then scenes as `## sc01: <title>` with action lines and
dialogue. Keep stage directions visual and concrete: what a camera could see. Mark every line of
dialogue with its speaker; the editor builds the dialogue track from it.

## From script to shots

```bash
scripts/studio new scene sc01 --title "Kitchen, morning"
scripts/studio new shot sc01-sh010 --title "Mina reaches for the kettle" --duration 4
```

Then fill in the shot contract (`production/scenes/sc01/shots/sh010/shot.yaml`, `spec:`):

| Field | What to write |
| --- | --- |
| `purpose` | why the shot exists for the story (one sentence) |
| `duration_s` | screen time; check the target models' durations (`scripts/studio providers`) |
| `characters`, `environment`, `props` | catalog ids and versions (`{asset: mina, version: 2}`) |
| `actions` | ordered beats: `{order: 1, who: mina, action: "...", start_s: 0, end_s: 2}` |
| `continuity` | what carries over from the previous shot and into the next |
| `acceptance` | observable criteria the continuity supervisor can check from frames |
| `strategy.capability` | a first guess (image-to-video is the usual default); the animator decides |

Leave camera and lighting detail to the cinematographer; leave the model to the animator.

## Making shots achievable

AI video models render one simple, continuous action well and sequences badly. For each shot:

- one subject doing one thing, or one camera move over a still subject;
- no hidden state the model must remember (a prop appearing from off-screen, a costume change);
- hands, text, fast motion and crowded interactions are high-risk: give them their own shot, a
  closer framing, an intermediate keyframe, or cut around them;
- durations inside the model's limits; longer beats become two shots with a matching cut.

Write acceptance criteria as facts visible in frames: "Mina holds the kettle in her right hand
by the end", "the window is screen-left", not "it feels warm".

## Storyboards

Panels go in the shot's `references/` (named `storyboard*.png`) or the scene's `storyboard/`.
Sources, cheapest first: the owner's sketches, simple compositions, then cheap image jobs
(`scripts/studio generate-media scenes/sc01/storyboard --model <cheap image model> --prompt ...`,
capped by the loose-job limit). Boards show composition and staging, not final style.

## Animatic

```bash
scripts/studio animatic sc01
```

Holds each shot's storyboard panel (or first keyframe, or a numbered card) for its duration and
writes `production/scenes/sc01/animatic/animatic.mp4` with `animatic.json`. Review pacing with the
director and the owner before shots go to keyframes; changing a duration here is free, after
generation it is not.

## Status

`scripts/studio shot status <shot> storyboarded` when the spec has no TODOs and the board exists.
