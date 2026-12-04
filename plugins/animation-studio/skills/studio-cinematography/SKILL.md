---
name: studio-cinematography
description: Define camera, framing, lens, lighting, composition and movement for animated shots, and create first, last and intermediate keyframes and other visual references (pose, depth, reference video) that constrain video models while keeping adjacent shots continuous. Use when preparing a shot's camera and lighting, making or attaching keyframes, or checking spatial and visual continuity between shots.
---

# Cinematography and keyframes

## Camera and lighting in the shot contract

```yaml
camera:
  framing: medium close-up        # extreme wide | wide | full | medium | medium close-up | close-up | insert
  angle: eye level, 3/4 from screen-left
  movement: slow push-in, 10% over the shot     # or static, pan left, dolly, crane, handheld
  lens_mm: 50
  notes: Mina stays on the left third; window light camera-right
lighting: Warm low morning sun through the window camera-right, soft fill from the room, no rim.
```

Video models follow simple, explicit camera language best. One movement per shot. Name the
direction, speed and end state.

## Keyframes

| Role | When |
| --- | --- |
| `first_frame` | image-to-video: almost always; it fixes composition, character and style |
| `last_frame` | when the end state matters (a prop placed, a character arriving) and the model supports first/last-frame conditioning |
| `intermediate_frame` | complex movement, with `at_s`; only for models that accept them |

Ways to make them, best first:

1. From the previous shot's approved take (its last frame) for a continuous cut: extract with
   `scripts/studio frames <shot> <take>` and attach the frame you need.
2. From motion blocking renders (`first.png`, `last.png`; skill `studio-motion-blocking`) used as
   composition guides for an image model, or directly as pose/depth references.
3. With an image model using canonical assets as references:
   `scripts/studio generate-media scenes/sc01/shots/sh010/keyframes --model <image model> --prompt-file ... --ref reference_image=assets/characters/mina/v002/turnaround.png`.

Attach and record:

```bash
scripts/studio keyframe sc01-sh010 first_frame --from-take scenes/sc01/shots/sh010/keyframes/takes/i002#3
scripts/studio keyframe sc01-sh010 last_frame --file scenes/sc01/shots/sh010/motion/last.png
scripts/studio reference sc01-sh010 depth --file scenes/sc01/shots/sh010/motion/depth.png
scripts/studio spec sync sc01-sh010
scripts/studio shot status sc01-sh010 keyframes-ready
```

Keyframes are copied to new versioned files (`first-frame-v1.png`, …), never overwritten.

## Continuity between shots

- Screen direction: keep the 180-degree line within a scene unless a deliberate crossing is shot.
- Eyelines and positions: a character exiting frame-right enters the next shot frame-left.
- Light: same key direction, color and time of day within continuous action.
- Props and wardrobe: as they ended in the previous shot.
- Match cuts: the next shot's first frame is built from the previous approved take's last frame.

Write the inherited facts in the shot's `continuity` list so the continuity supervisor checks them.

## After approval

An approved spec is frozen with its keyframes (the approval records their hashes). To change a
frame, the director bumps the spec version (`scripts/studio spec bump`) and requests approval again.
