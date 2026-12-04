---
name: studio-motion-blocking
description: Create rough motion-blocking and reference media for animated shots - timing, positions, camera paths and first/last frame guides - with headless Blender (scripts/studio-blocking.py) or simple FFmpeg tools, for video models that accept motion, pose, depth or reference video inputs. Use when a shot's action or camera path is too specific for a text prompt, or when a model needs a motion reference.
---

# Motion blocking and reference creation

Blocking is the cheapest way to pin down what moves where and when. It costs only local compute.

## When to block

- the action has specific timing or paths (walks to a mark, a prop handed over);
- the camera move must match another shot;
- the strategy uses `motion-transfer`, `reference-video`, `video-to-video`, `pose-conditioning`
  or `depth-conditioning` and needs an input video or maps;
- first and last keyframes need consistent staging.

## Blender (headless)

The production ships `scripts/studio-blocking.py`. Write a blocking spec next to the shot
(`production/scenes/<sc>/shots/<sh>/motion/blocking.json`):

```json
{
  "duration_s": 4, "fps": 24, "resolution": [960, 540], "ground": true,
  "camera": {"location": [0, -7, 1.6], "look_at": [0, 0, 1.1], "lens_mm": 40,
             "keys": [{"t": 0, "location": [0, -7, 1.6]}, {"t": 4, "location": [0, -5.5, 1.5]}]},
  "actors": [{"name": "mina", "shape": "capsule", "height": 1.5, "color": [0.9, 0.5, 0.3],
              "keys": [{"t": 0, "location": [-1.5, 0, 0], "rotation_z_deg": -90},
                       {"t": 3, "location": [0.5, 0, 0], "rotation_z_deg": -90}]}],
  "props": [{"name": "kettle", "shape": "cube", "size": 0.3, "keys": [{"t": 0, "location": [0.8, 0.2, 0.9]}]}]
}
```

Coordinates are meters, Z up, the figure faces +Y at rotation 0 (a small nose marks the front).
Render:

```bash
blender --background --factory-startup --python-exit-code 1 \
  --python scripts/studio-blocking.py -- \
  production/scenes/sc01/shots/sh010/motion/blocking.json production/scenes/sc01/shots/sh010/motion/blocking-v1
```

Outputs: `blocking.mp4` (or a PNG sequence where this Blender cannot write video), `first.png`,
`last.png`, and `blocking.blend` for hand adjustments. The script only reads the JSON it is
given and writes inside the output directory.

Attach what the strategy needs:
`scripts/studio reference <shot> motion_reference --file <dir>/blocking.mp4`,
`scripts/studio keyframe <shot> first_frame --file <dir>/first.png` (as a composition guide only
when the style allows; usually an image model restyles it first).

Blender is not installed by the studio. If `blender` is missing, say so and use the fallback.

## Without Blender

- Timing: the animatic (`scripts/studio animatic`) with the shot's durations.
- Staging stills: a quick image job or the owner's sketch as `reference_image`.
- An existing approved take as `reference_video` or `source_video` for continuity.

## Limits

Blocking shows positions and timing, not performance. Do not expect models to copy limb motion
from capsules; for gestures, use pose references from a model that accepts them, or describe the
gesture in the prompt and check it in review.
