---
name: studio-editing
description: Edit an animated production - timeline manifests that reference approved takes, trims and transitions, dialogue, music, sound effects, subtitles and titles, reproducible FFmpeg renders with render.json and render.sh, Remotion for programmatic graphics, draft versus locked cuts, and never substituting unapproved footage. Use when assembling a sequence or the film, adding sound or titles, or rendering an export.
---

# Video editing and export

## Timelines

`production/edits/<name>.yaml` (schema `animation-studio/timeline@1`); `main.yaml` is the film.

```yaml
output: {resolution: 1920x1080, fps: 24, video_codec: libx264, crf: 18, pix_fmt: yuv420p, audio_codec: aac, audio_rate: 48000}
video:
  - {shot: sc01-sh010, in_s: 0.2, out_s: 3.8, transition: {type: fade-from-black, duration_s: 0.5}}
  - {shot: sc01-sh020, take: approved, in_s: 0, out_s: 2.5, transition: {type: crossfade, duration_s: 0.3}, use_clip_audio: false}
  - {path: titles/end-card.mp4, sha256: <sha256>, in_s: 0}
audio:
  - {path: audio/music/theme-v2.wav, sha256: <sha256>, start_s: 0, gain_db: -8, fade_in_s: 1, duration_s: 30, fade_out_s: 2}
  - {path: audio/dialogue/sc01-mina-01.wav, sha256: <sha256>, start_s: 1.2}
subtitles: {path: edits/main.en.srt, sha256: <sha256>, language: eng}
```

- `take: approved` (default) resolves to the shot's approved take at render time.
- A named take that is not the approved one renders only with `--draft`, and the export is
  labelled DRAFT. Never substitute footage: a missing approval is a gap to report.
- Files that are not takes are pinned by sha256 (`sha256sum`/`shasum -a 256`), so a changed file
  fails the render instead of slipping in.
- Transitions: `cut` (default), `crossfade` (overlaps the previous clip), `fade-from-black`
  (first clip).

## Sound

- Dialogue, music and effects go in `production/audio/<kind>/`. Sources: the owner, licensed
  libraries (note the license in the clip `note`), or audio models via
  `scripts/studio generate-media audio/<kind> --model <model> --text "..."` (budget-checked).
- Lip sync is a generation job on a shot (capability `lip-sync`, inputs `source_video` and
  `audio`), reviewed and approved like any take.
- Mix levels with `gain_db`; keep dialogue clear of music (music around -12 to -18 dB under dialogue).

## Subtitles and titles

- Subtitles: SRT muxed as soft subtitles (`mov_text`); burn-in is not done by the tooling.
- Simple title cards: a still image or a short clip referenced by path.
- Programmatic graphics (animated titles, lower thirds, data overlays): Remotion, rendered to a
  file (`npx remotion render <entry> <composition-id> production/titles/<name>.mp4`) and
  referenced by path and sha256. Remotion is free for individuals and companies of up to 3
  people; larger companies need a company license: check with the owner before using it.

## Rendering

```bash
scripts/studio render main --dry-run     # resolved clips and the exact ffmpeg command
scripts/studio render main               # exports/main/main-cut/main-cut.mp4 (+ render.json, render.sh)
scripts/studio render main --draft       # allows named unapproved takes; name ends in -DRAFT
scripts/studio render main --out main-v2 # a new export name; exports are never overwritten
```

`render.json` records every input with its sha256, the timeline hash, the ffmpeg version and
argument vector; `render.sh` reruns the same command from the repository root.

## Locking the cut

When the owner is happy with a cut, the director files `scripts/studio request timeline main`;
after approval, `scripts/studio render main` produces the final export (named after the
timeline, without `-cut`) and marks the shots in it `edited`. Any later change to the timeline
needs a new lock request.
