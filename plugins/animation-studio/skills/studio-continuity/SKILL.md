---
name: studio-continuity
description: Independently evaluate generated takes and assets for an animated production against shot-specific acceptance criteria and continuity - character identity, action accuracy, visual consistency, camera movement, object permanence, timing - using frame extraction, contact sheets and video-capable models where available, and write an evidence-backed review with explicit limitations and a recommendation. Use when reviewing a take or asset, or deciding whether to approve, revise or escalate.
---

# Continuity and quality evaluation

The reviewer is independent of the animator and never changes what it reviews. A review is
evidence plus judgment plus honesty about what could not be seen.

## Start a review

```bash
scripts/studio review init sc01-sh010 t003 --model <the model you are running on>
scripts/studio frames sc01-sh010 t003 [--fps 4]   # frames/ and contact-sheet.png in reviews/evidence/t003/
```

`review init` writes `reviews/t003-rN.yaml` bound to the take's media sha256 and spec version,
with one entry per acceptance criterion. Read the spec of that version before the animator's
notes or prompt.

## What to check

| Check | Look for |
| --- | --- |
| identity | face, proportions, colors, costume against the canonical design sheet and turnaround |
| action | each ordered action happens, by the right character, in order, completed |
| visual_consistency | style guide: palette, rendering, line; no drift within the take |
| camera | framing, angle and movement as specified; no unrequested cuts or zooms |
| object_permanence | props and background elements do not appear, vanish, duplicate or morph |
| timing | beats land near their start/end times; the take covers the shot's duration |
| continuity | matches the previous approved shot's end and the next shot's start (positions, screen direction, light, props) |

Frames at 2 per second miss fast events: for hands, contact and quick actions extract at a higher
rate around the moment (`--fps 8`) and say so in `methods`. If a video-capable model is available
to you, use it on the take and name it; otherwise say the review is frame-based.

## Writing the review

- `criteria`: each `pass`, `fail` or `uncertain` with specific evidence ("frames 0012–0018: right
  hand on the handle").
- `checks`: the seven dimensions above, with a short note each (`n/a` when irrelevant).
- `findings`: `blocking` (fails a criterion or breaks continuity), `major`, `minor`, `note`; with
  `at_s` where possible.
- `limitations`: required; what frames and models cannot establish here, and anything not
  verified (for example "lip sync not judged: no audio in the take").
- `confidence`: high, medium or low.
- `recommendation`: `approve` only if every criterion passes and there is no blocking finding
  (`scripts/studio check` enforces both); `revise` with what to change; `escalate` when the
  question is the owner's taste or you could not establish enough.
- `methods`, `evidence` (paths under `reviews/evidence/`), `summary`.

Then `scripts/studio check` and report the file and the recommendation to the director. The
director files the take request; the owner approves. You never approve, reject, regenerate,
re-encode, move or delete media; changed media fails `scripts/studio check`.

## Assets

For candidate asset versions, review the files against the style guide and earlier canonical
versions the same way, and write the review in your report to the director (asset reviews have no
manifest of their own in this release).
